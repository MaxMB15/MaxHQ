// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the paperclip does: it asks where a photo, video or file comes from,
// opens that picker, and stages what you pick for the box that asked. An
// agent's box and the dispatcher's share it.

import { useEffect, useEffectEvent, useMemo } from "react";
import { useStore } from "zustand";

import type { Staging } from "@maxhq/shared/composer/staging";
import { t } from "@maxhq/shared/i18n";

import { whileLinked } from "../../platform/background";
import { choose } from "../../ui/choose";
import { type Picked, type PickFrom, pickFiles } from "./attach";
import { createPicking, pickingOf } from "./picking";

export type AttachTo = {
	/** The box's files, or null for a box that takes none now. */
	readonly staging: Staging | null;
	/** Whether the device takes uploads, so a file of any size goes, or only its bytes. */
	readonly uploads: () => boolean;
	/** Gets the keys of the files that are on their way, in order. */
	readonly onAdded: (keys: readonly string[]) => void;
	/** Gets why a file stayed out, or null once all are in. */
	readonly onFailure: (failure: string | null) => void;
};

export type Attach = {
	/** Asks where a photo, video or file comes from, and adds what you pick there. */
	readonly open: () => void;
	/** Whether a pick is under way, which a message waits for. */
	readonly going: boolean;
	/** Stops waiting for a pick that takes a while, or null while there's none to say so of. */
	readonly onStopWaiting: (() => void) | null;
};

// For a box that takes no files, whose paperclip never shows.
const NO_PICKS = createPicking();

/** Stages what you picked, and says what stayed out. */
const add = (
	picked: Picked,
	staging: Staging,
	{ uploads, onAdded, onFailure }: Omit<AttachTo, "staging">
) => {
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

/**
 * The paperclip of a box. What you picked goes in once it has come, also
 * when that's after you left the box and came back.
 */
export const useAttach = (to: AttachTo): Attach => {
	const { staging, uploads } = to;
	const picking = useMemo(() => (staging ? pickingOf(staging) : NO_PICKS), [staging]);
	const { going, shown, start, stop } = useStore(picking);
	const take = useEffectEvent((picked: Picked) => {
		if (staging) add(picked, staging, to);
	});
	useEffect(() => picking.getState().into((picked) => take(picked)), [picking]);
	// Android's pickers cover the app, which would close the links.
	const from = (where: PickFrom) => () =>
		start(() => whileLinked(() => pickFiles(where, uploads())));
	return {
		open: () =>
			choose(t("Add a photo, video or file"), [
				{ label: t("Photos and videos"), pick: from("library") },
				{ label: t("Take photo"), pick: from("camera") },
				{ label: t("Choose file"), pick: from("files") },
			]),
		going,
		onStopWaiting: shown ? stop : null,
	};
};
