// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the paperclip does: it asks where a photo or file comes from, opens
// that picker, and stages what you pick for the box that asked. An agent's
// box and the dispatcher's share it.

import type { Staging } from "@maxhq/shared/composer/staging";
import { t } from "@maxhq/shared/i18n";

import { choose } from "../../ui/choose";
import { type PickFrom, pickFiles } from "./attach";

export type ChooseFiles = {
	readonly staging: Staging;
	/** Whether the device takes uploads, so a file of any size goes, or only its bytes. */
	readonly uploads: () => boolean;
	/** Gets the keys of the files that are on their way, in order. */
	readonly onAdded: (keys: readonly string[]) => void;
	/** Gets why a file stayed out, or null once all are in. */
	readonly onFailure: (failure: string | null) => void;
};

const add = async (
	from: PickFrom,
	{ staging, uploads, onAdded, onFailure }: ChooseFiles
): Promise<void> => {
	const picked = await pickFiles(from);
	if ("failure" in picked) {
		onFailure(picked.failure);
		return;
	}
	const added: string[] = [];
	let refused: string | null = null;
	const uploading = uploads();
	for (const file of picked.files) {
		const result = staging.getState().addPicked(file, uploading);
		if ("key" in result) added.push(result.key);
		else refused = result.refused;
	}
	onFailure(refused);
	if (added.length > 0) onAdded(added);
};

/** Asks where a photo or file comes from, and adds what you pick there. */
export const chooseFiles = (setup: ChooseFiles): void =>
	choose(t("Add a photo or file"), [
		{ label: t("Photo library"), pick: () => void add("library", setup) },
		{ label: t("Take photo"), pick: () => void add("camera", setup) },
		{ label: t("Choose file"), pick: () => void add("files", setup) },
	]);
