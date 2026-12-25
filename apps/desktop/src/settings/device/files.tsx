// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The cards for what agents' work leaves on a device's disk, each fed from
// the device's settings: the worktrees, the folder for new checkouts, what
// goes once its work is finished, the files saved around turns, the files in
// old conversations, and the pictures fitted for agents.

import { filledCleanUp } from "@maxhq/shared/clean-up/settings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { filledWorktreeSettings } from "@maxhq/shared/settings/device-settings";
import { filledPictures } from "@maxhq/shared/settings/pictures";
import { filledSavedFiles } from "@maxhq/shared/settings/saved-files";
import { savePart } from "@maxhq/shared/settings/use-device-save";

import { AttachmentsCard } from "../attachments-settings";
import { CheckoutsCard } from "../checkout-folder";
import { CleanUpCard } from "../clean-up";
import { Section } from "../controls";
import { PictureRows } from "../picture-fit";
import { SavedFilesCard } from "../saved-files";
import { deviceCardId } from "../store";
import { WorktreesCard } from "../worktree-settings";
import type { DeviceCardProps } from "./card";

export const Worktrees = ({ device, name, saver, why }: DeviceCardProps) => (
	<WorktreesCard
		device={device}
		name={name}
		shown={filledWorktreeSettings(saver.shown.worktrees)}
		why={why.worktrees}
		saver={savePart(saver, "worktrees")}
		fetches={{
			on: saver.shown.fetch_worktrees,
			why: why.fetchWorktrees,
			saver: savePart(saver, "fetch_worktrees"),
		}}
	/>
);

export const Checkouts = ({ device, name, saver, why }: DeviceCardProps) => (
	<CheckoutsCard
		device={device}
		name={name}
		kept={saver.shown.checkout_folder ?? null}
		why={why.checkouts}
		note={saver.noteFor("checkout_folder")}
		onSave={(checkout_folder) => void saver.save("checkout_folder", { checkout_folder })}
	/>
);

export const FinishedWork = ({ device, name, saver, why }: DeviceCardProps) => (
	<CleanUpCard
		device={device}
		name={name}
		shown={filledCleanUp(saver.shown.clean_up)}
		why={why.cleanUp}
		saver={savePart(saver, "clean_up")}
	/>
);

export const SavedFiles = ({ device, name, os, saver, why }: DeviceCardProps) => (
	<SavedFilesCard
		device={device}
		name={name}
		os={os}
		shown={filledSavedFiles(saver.shown.saved_files)}
		why={why.savedFiles}
		saver={savePart(saver, "saved_files")}
	/>
);

export const Attachments = ({ name, saver, why }: DeviceCardProps) => (
	<AttachmentsCard
		name={name}
		days={saver.shown.attachment_days}
		why={why.attachments}
		saver={savePart(saver, "attachment_days")}
	/>
);

export const Pictures = ({ name, saver, why }: DeviceCardProps) => {
	useI18n();
	return (
		<Section
			title={translate("Pictures")}
			id={deviceCardId("pictures")}
			label={translate("Pictures on {{name}}", { name })}
			hint={translate("On by default, at each vendor's limits")}
		>
			<PictureRows
				pictures={filledPictures(saver.shown.pictures)}
				why={why.pictures}
				saver={savePart(saver, "pictures")}
			/>
		</Section>
	);
};
