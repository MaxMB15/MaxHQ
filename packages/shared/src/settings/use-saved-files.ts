// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the settings for saved files do on the desktop and on the phone,
// apart from drawing them: what they take now, deleting them all, and a
// project's switch.

import { useEffect, useState } from "react";

import type { DeviceId, ProjectId, SavedSpace } from "../bindings";
import { failureOf } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

import { savesFiles, savesLarge } from "./saved-files";

/** How a change went, in words. */
type Note = { readonly text: string; readonly error: boolean };

/** What a device's saved files take, and the button that deletes them. */
export type SavedSpaceLook = {
	/** What they take, or null until the device says. */
	readonly space: SavedSpace | null;
	readonly busy: boolean;
	readonly note: Note | null;
	/** Deletes them all. It asks nothing, so ask first. */
	readonly remove: () => Promise<void>;
};

/** Asks `device` what its saved files take while it's `live`, and again after they go. */
export const useSavedSpace = (
	source: Pick<DataSource, "readSavedFiles" | "deleteSavedFiles">,
	device: DeviceId,
	live: boolean
): SavedSpaceLook => {
	const [found, setFound] = useState<{ device: DeviceId; space: SavedSpace } | null>(null);
	const [asked, setAsked] = useState(0);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<Note | null>(null);

	useEffect(() => {
		if (!live) return;
		let current = true;
		const read = async () => {
			const result = await source.readSavedFiles(device).catch(() => null);
			if (!current || result?.status !== "ok" || result.data.status !== "saved_files") return;
			setFound({ device, space: result.data.space });
		};
		void read();
		return () => {
			current = false;
		};
	}, [source, device, live, asked]);

	const remove = async () => {
		if (busy) return;
		setBusy(true);
		setNote({ text: t("Deleting"), error: false });
		try {
			const failure = failureOf(await source.deleteSavedFiles(device));
			setNote(
				failure ? { text: failure, error: true } : { text: t("Deleted"), error: false }
			);
		} catch (error) {
			console.warn("Couldn't delete the saved files", error);
			setNote({ text: t("Couldn't delete it. Try again."), error: true });
		} finally {
			setBusy(false);
			setAsked((times) => times + 1);
		}
	};
	return { space: found?.device === device ? found.space : null, busy, note, remove };
};

/** A project's switch for saving its files on a device whatever their number. */
export type ProjectSaving = {
	/** Whether the device's `maxd` saves files at all. */
	readonly knows: boolean;
	readonly large: boolean;
	readonly note: Note | null;
	readonly set: (large: boolean) => Promise<void>;
};

/** The switch over what the device keeps for the project. */
export const useProjectSaving = (
	source: Pick<DataSource, "setProjectSaving">,
	view: ViewState,
	project: ProjectId,
	device: DeviceId
): ProjectSaving => {
	const kept = savesLarge(view, project, device);
	// Your pick, until the device reports it or refuses.
	const [picked, setPicked] = useState<{ large: boolean; from: boolean } | null>(null);
	const [note, setNote] = useState<Note | null>(null);
	const set = async (large: boolean) => {
		setPicked({ large, from: kept });
		setNote({ text: t("Saving"), error: false });
		try {
			const failure = failureOf(await source.setProjectSaving(device, project, large));
			if (failure) setPicked(null);
			setNote(failure ? { text: failure, error: true } : { text: t("Saved"), error: false });
		} catch (error) {
			console.warn("Couldn't save the project settings", error);
			setPicked(null);
			setNote({ text: t("Couldn't save it. Try again."), error: true });
		}
	};
	return {
		knows: savesFiles(view, device),
		large: picked && picked.from === kept ? picked.large : kept,
		note,
		set,
	};
};
