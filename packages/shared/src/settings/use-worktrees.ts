// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the worktree settings do on the desktop and on the phone, apart from
// drawing them: what you typed and haven't saved, which the device's next
// report drops, whether it can be saved or reset, and the save.

import { useState } from "react";

import {
	DEFAULT_WORKTREES_FOLDER,
	type DeviceId,
	type ProjectId,
	type WorktreeSettings,
} from "../bindings";
import { failureOf } from "../data/failure";
import type { DataSource } from "../data/source";
import { useInCheckout } from "../folders/checkout";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { DEFAULT_WORKTREE_KIT, makesWorktrees, worktreeKitOn } from "../workspaces/worktrees";

import { takesWork } from "./move-limits";
import {
	sameKit,
	type WorktreeDraft,
	worktreeDraftOf,
	worktreeFolderOn,
	worktreeKitOf,
} from "./worktrees";

/** The field for a folder a device's settings name, such as the one for worktrees. */
export type FolderField = {
	readonly folder: string;
	readonly type: (text: string) => void;
	/** Whether there's anything to save. */
	readonly changed: boolean;
	readonly save: () => void;
	/** Whether there's anything to reset. */
	readonly resets: boolean;
	/** Goes back to the default, which saves only when the device keeps another. */
	readonly reset: () => void;
};

/**
 * The field over the folder the device has now, `standard` unless you
 * picked one. `onSave` sends another.
 */
const useFolder = (
	kept: string,
	standard: string,
	onSave: (folder: string) => void
): FolderField => {
	// What you typed, dropped once the device reports another folder.
	const [typed, setTyped] = useState<{ text: string; from: string } | null>(null);
	const folder = typed && typed.from === kept ? typed.text : kept;
	const changed = folder.trim() !== kept;
	const saveFolder = (next: string) => {
		setTyped(null);
		onSave(next);
	};
	return {
		folder,
		type: (text) => setTyped({ text, from: kept }),
		changed,
		save: () => {
			if (changed) saveFolder(folder.trim() || standard);
		},
		resets: kept !== standard || changed,
		reset: () => (kept === standard ? setTyped(null) : saveFolder(standard)),
	};
};

/** The folder for worktrees in the settings the device has now. `onSave` sends them. */
export const useWorktreesFolder = (
	shown: Required<WorktreeSettings>,
	onSave: (worktrees: Required<WorktreeSettings>) => void
): FolderField =>
	useFolder(shown.folder, DEFAULT_WORKTREES_FOLDER, (folder) => onSave({ ...shown, folder }));

/**
 * The folder for the checkouts moves make on a device, empty for the one its
 * other checkouts are in. `onSave` sends it.
 */
export const useCheckoutFolder = (
	kept: string | null,
	onSave: (folder: string | null) => void
): FolderField => useFolder(kept ?? "", "", (folder) => onSave(folder || null));

/** The form for what a project's new worktrees get on one device. */
export type ProjectWorktreesForm = {
	/** Whether the project's folder there is a git checkout. Nothing shows until that's known. */
	readonly shows: boolean;
	/** Whether the device's `maxd` makes worktrees. */
	readonly knows: boolean;
	/** Whether it takes an agent's work along to another device. */
	readonly moves: boolean;
	readonly draft: WorktreeDraft;
	readonly set: (change: Partial<WorktreeDraft>) => void;
	readonly changed: boolean;
	readonly resets: boolean;
	/** Fills in the defaults, for you to save. */
	readonly reset: () => void;
	readonly busy: boolean;
	/** How the save went, in words. */
	readonly note: { readonly text: string; readonly error: boolean } | null;
	readonly save: () => Promise<void>;
};

/** The form over what the device keeps for the project. */
export const useProjectWorktrees = (
	source: Pick<DataSource, "listFolder" | "setProjectWorktrees">,
	view: ViewState,
	project: ProjectId,
	device: DeviceId
): ProjectWorktreesForm => {
	const remote = view.tables.project.get(project)?.repo != null;
	const inside = useInCheckout(source, remote ? null : worktreeFolderOn(view, project, device));
	const kept = worktreeKitOn(view, project, device);
	// What you typed, kept until the device reports something new.
	const [edit, setEdit] = useState<{ draft: WorktreeDraft; from: string } | null>(null);
	const [note, setNote] = useState<ProjectWorktreesForm["note"]>(null);
	const [busy, setBusy] = useState(false);
	const from = JSON.stringify(kept);
	const draft = edit && edit.from === from ? edit.draft : worktreeDraftOf(kept);
	const kit = worktreeKitOf(draft);
	const changed = !sameKit(kit, kept);
	const set = (change: Partial<WorktreeDraft>) => {
		setNote(null);
		setEdit({ draft: { ...draft, ...change }, from });
	};
	const save = async () => {
		if (!changed || busy) return;
		setBusy(true);
		setNote({ text: t("Saving"), error: false });
		try {
			const failure = failureOf(await source.setProjectWorktrees(device, project, kit));
			setNote(failure ? { text: failure, error: true } : { text: t("Saved"), error: false });
		} catch (error) {
			console.warn(t("Couldn't save the worktree settings"), error);
			setNote({ text: t("Couldn't save it. Try again."), error: true });
		} finally {
			setBusy(false);
		}
	};
	return {
		shows: remote || inside === true,
		knows: makesWorktrees(view, device),
		moves: takesWork(view, device),
		draft,
		set,
		changed,
		resets: !sameKit(kit, DEFAULT_WORKTREE_KIT),
		reset: () => set(worktreeDraftOf(DEFAULT_WORKTREE_KIT)),
		busy,
		note,
		save,
	};
};
