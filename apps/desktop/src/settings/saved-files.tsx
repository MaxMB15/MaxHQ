// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for the files a device saves around its agents' turns: whether
// it does, what it leaves out, how large a checkout, how long and how much,
// what they take now, and the button that deletes them all. A project has a
// switch of its own on each device that has it in a folder, for a project
// with more files than the device saves.

import { type Services, useServices, useSteadyView } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Switch } from "@/components/ui/switch";

import type { DeviceId, ProjectId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import {
	deleteSavedQuestion,
	SAVED_FILES_WORDS,
	type SavedFiles,
	savedFilesHint,
	savedFilesOf,
	savedFilesRows,
	savedSpaceText,
	saveLargeHint,
} from "@maxhq/shared/settings/saved-files";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";
import { useProjectSaving, useSavedSpace } from "@maxhq/shared/settings/use-saved-files";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { Row, SECONDARY, Section } from "./controls";
import { SettingPicker } from "./setting-picker";
import { deviceCardId } from "./store";

/** The card's heading and labels, for the settings search and the guide. */
export const savedFilesTerms = (): [string, ...string[]] => [
	SAVED_FILES_WORDS.title,
	SAVED_FILES_WORDS.on,
	SAVED_FILES_WORDS.left,
	translate("Largest checkout"),
	translate("Keep them for"),
	translate("Use at most"),
	SAVED_FILES_WORDS.space,
	SAVED_FILES_WORDS.remove,
];

/** What the saved files take, and the button that deletes them. */
const SavedNow = ({ device, name, off }: { device: DeviceId; name: string; off: boolean }) => {
	useI18n();
	const services: Services = useServices();
	const { space, busy, note, remove } = useSavedSpace(services.source, device, !off);
	const ask = async () => {
		if (await requestConfirm(services, deleteSavedQuestion(name))) await remove();
	};
	return (
		<Row
			title={SAVED_FILES_WORDS.space}
			sub={space ? savedSpaceText(space) : off ? null : translate("Counting")}
			note={note}
		>
			<button
				type="button"
				className={SECONDARY}
				disabled={off || busy || !space || space.bytes === 0}
				onClick={() => void ask()}
			>
				{SAVED_FILES_WORDS.remove}
			</button>
		</Row>
	);
};

/** The card on a device's tab. */
export const SavedFilesCard = ({
	device,
	name,
	os,
	shown,
	why,
	saver,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** The device's system. */
	os: string | undefined;
	shown: SavedFiles;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	saver: PartSave<"saved_files">;
}) => {
	useI18n();
	const off = why.off;
	return (
		<Section
			title={SAVED_FILES_WORDS.title}
			id={deviceCardId("saved-files")}
			label={translate("Files saved for rewinding on {{name}}", { name })}
			hint={translate("On by default")}
		>
			<Row
				title={SAVED_FILES_WORDS.on}
				sub={why.reason ?? savedFilesHint(name, os)}
				note={saver.noteFor("on")}
			>
				<Switch
					aria-label={SAVED_FILES_WORDS.on}
					checked={shown.on && !off}
					disabled={off}
					onCheckedChange={(on) => saver.save({ ...shown, on }, "on")}
				/>
			</Row>
			<Row title={SAVED_FILES_WORDS.left} sub={SAVED_FILES_WORDS.leftSub} />
			{savedFilesRows(shown).map((row) => (
				<Row key={row.key} title={row.label} sub={row.sub} note={saver.noteFor(row.key)}>
					<SettingPicker
						label={row.label}
						value={String(shown[row.key])}
						options={row.options}
						onChange={(value) =>
							saver.save({ ...shown, [row.key]: Number(value) }, row.key)
						}
						disabled={off || !shown.on}
					/>
				</Row>
			))}
			<SavedNow device={device} name={name} off={off} />
		</Section>
	);
};

/** The project's switch on one device, or nothing while its `maxd` saves no files. */
export const ProjectSavedFiles = ({
	project,
	device,
}: {
	project: ProjectId;
	device: DeviceId;
}) => {
	useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const now = useNow(5000);
	const name = deviceName(view, device);
	const live = isLive(view, device, now);
	const saving = useProjectSaving(source, view, project, device);
	if (!saving.knows) return null;
	return (
		<Section
			title={translate("Files saved for rewinding on {{name}}", { name })}
			hint={
				live
					? translate("Kept on the device")
					: translate("Connect to {{name}} to change it", { name })
			}
		>
			<Row
				title={SAVED_FILES_WORDS.large}
				sub={saveLargeHint(view, device, name)}
				note={saving.note}
			>
				<Switch
					aria-label={SAVED_FILES_WORDS.large}
					checked={saving.large}
					disabled={!live || !savedFilesOf(view, device).on}
					onCheckedChange={(on) => void saving.set(on)}
				/>
			</Row>
		</Section>
	);
};
