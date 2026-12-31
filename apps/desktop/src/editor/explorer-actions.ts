// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you do to files and folders in the Explorer: make, rename, move and
// delete them, each with the open tabs going along. A delete can be undone,
// so only one that takes unsaved changes with it asks.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { Services } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { editorPanes, editorParams, homeGroup, moveTabs } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import type { FilesAt } from "@maxhq/shared/bindings";
import { FilesRefused, StillDeleting } from "@maxhq/shared/editor/files";
import { folderOf, inFolder, isUnder } from "@maxhq/shared/editor/paths";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { t } from "@maxhq/shared/i18n";
import { perSource } from "@maxhq/shared/lib/per-source";

import { editorTakes, openAt, type OpenInEditor } from "./open";
import { keyOf, sessionAt } from "./sessions";

/** What just happened, under the tree: a delete to undo, or what went wrong. */
export type Said = {
	readonly text: string;
	readonly undo: (() => Promise<void>) | null;
	readonly count: number;
};

type State = { readonly said: Said | null };

const storeOf = perSource<Services, StoreApi<State>>(() =>
	createStore<State>(() => ({ said: null }))
);

/** What the Explorer says, for its view. */
export const saidIn = (services: Services): StoreApi<State> => storeOf(services);

let count = 0;

const say = (services: Services, text: string, undo: Said["undo"] = null) =>
	storeOf(services).setState({ said: { text, undo, count: (count += 1) } });

/** Takes what the Explorer says away. */
export const unsay = (services: Services): void => storeOf(services).setState({ said: null });

const failed = (services: Services, error: unknown, undo: Said["undo"] = null) =>
	say(services, error instanceof Error ? error.message : String(error), undo);

/** Reads folders again now, so a change of yours shows before the watch hears of it. */
const lookAgain = (session: EditorSession, folders: readonly string[]): Promise<void> => {
	const { folders: held } = session.explorer.store.getState();
	return session.explorer.changed({
		folders: [...new Set(folders)].filter((folder) => held.has(folder)),
		files: [],
		marks: true,
	});
};

/** The folder of a row: itself for a folder, or the one a file is in. */
export const folderFor = (path: string, isFolder: boolean): string =>
	isFolder ? path : folderOf(path);

/** What's wrong with a name, or null. A new one may name folders on the way. */
export const nameProblem = (
	name: string,
	{ fresh, taken }: { readonly fresh: boolean; readonly taken: ReadonlySet<string> }
): string | null => {
	const parts = name.split("/");
	if (!fresh && parts.length > 1) return t("A name can't have a slash.");
	if (parts.some((part) => part === "" || part === "." || part === ".."))
		return t("That isn't a name a file can have.");
	if (parts.length === 1 && taken.has(name)) return t("{{name}} is there already.", { name });
	return null;
};

/** Makes a file or a folder, and opens the file. */
export const make = async (
	services: Services,
	at: FilesAt,
	session: EditorSession,
	folder: string,
	name: string,
	kind: "file" | "folder"
): Promise<void> => {
	const path = inFolder(folder, name);
	try {
		if (kind === "folder") await session.files.makeFolder(path);
		else await session.files.write(path, null, []);
		await lookAgain(session, [folder, folderOf(path)]);
		await session.explorer.reveal(path);
		if (kind === "file") openAt(services, at, path);
	} catch (error) {
		failed(services, error);
	}
};

/** Gives a file or a folder another path, and its tabs with it. */
export const move = async (
	services: Services,
	at: FilesAt,
	session: EditorSession,
	from: string,
	to: string
): Promise<void> => {
	if (from === to) return;
	try {
		await session.rename(from, to);
	} catch (error) {
		return failed(services, error);
	}
	const api = panesOf(services).api();
	if (api)
		moveTabs(
			api,
			(params) =>
				keyOf(params.at) === keyOf(at) && isUnder(params.path, from)
					? { ...params, path: to + params.path.slice(from.length) }
					: null,
			(params) => nameOf(params.path)
		);
	// A folder that was open stays open under its new name.
	const { expanded } = session.explorer.store.getState();
	await lookAgain(session, [folderOf(from), folderOf(to)]);
	for (const folder of expanded)
		if (isUnder(folder, from)) {
			await session.explorer.toggle(folder, false);
			await session.explorer.toggle(to + folder.slice(from.length), true);
		}
};

/** Deletes a file or a folder, with a way back. */
export const remove = async (
	services: Services,
	at: FilesAt,
	session: EditorSession,
	path: string
): Promise<void> => {
	const { open } = session.documents.store.getState();
	const unsaved = [...open.values()].filter((doc) => doc.dirty && isUnder(doc.path, path));
	const name = nameOf(path);
	if (
		unsaved.length > 0 &&
		!(await requestConfirm(services, {
			title: t("Delete {{name}}?", { name }),
			detail: t("It has changes you haven't saved, which are lost."),
			action: t("Delete"),
		}))
	)
		return;
	const api = panesOf(services).api();
	const shown = api
		? editorPanes(api).filter((pane) => {
				const params = editorParams(pane)!;
				return keyOf(params.at) === keyOf(at) && isUnder(params.path, path);
			})
		: [];
	const back = (undo: string) => async () => {
		try {
			await session.files.undelete(undo);
			unsay(services);
			await lookAgain(session, [folderOf(path)]);
		} catch (error) {
			// One the device didn't get to can be tried again.
			const again = error instanceof FilesRefused && error.why === "unreachable";
			failed(services, error, again ? back(undo) : null);
		}
	};
	try {
		const undo = await session.remove([path]);
		for (const pane of shown) pane.api.close();
		say(services, t("Deleted {{name}}", { name }), back(undo));
		await lookAgain(session, [folderOf(path)]);
	} catch (error) {
		if (error instanceof StillDeleting)
			say(
				services,
				t("Deleting {{name}} takes long. It may still go on.", { name }),
				back(error.undo)
			);
		else failed(services, error);
	}
};

/** Opens a file of the tree: in the editor, or a picture and the like in the viewer. */
export const openRow = (
	services: Services,
	at: FilesAt,
	path: string,
	options: OpenInEditor
): void => {
	const root = sessionAt(services, at)?.explorer.store.getState().root;
	if (editorTakes(path) || at.kind !== "agent" || !root)
		return openAt(services, at, path, options);
	const panes = panesOf(services);
	const api = panes.api();
	const home = api && homeGroup(api);
	panes.openFile(at.agent, `${root.path.replace(/\/$/, "")}/${path}`, {
		...(home ? { at: { group: home.id, side: "center" } } : { split: true }),
	});
};
