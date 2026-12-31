// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Leaving files with changes that aren't saved: one tab, the window, or the
// whole app as it quits, updates or gets uninstalled. It asks to save them,
// drop them or stay. The app waits for the answer only while this page says
// it has unsaved files, so the rest of the time nothing holds it up.

import type { Services } from "@/app/services";
import { requestAnswer } from "@/components/confirm";
import { answerLeaving, saysUnsaved } from "@/native/leaving";
import { editorPanes, editorParams } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import type { AgentId, FilesAt } from "@maxhq/shared/bindings";
import type { TextBuffer } from "@maxhq/shared/editor/documents";
import { nameOf } from "@maxhq/shared/folders/path";
import { t } from "@maxhq/shared/i18n";
import { perSource } from "@maxhq/shared/lib/per-source";

import { keyOf, panesShowing, sessionAt, unsavedFiles, watchUnsaved } from "./sessions";

/** Asks about a file's unsaved changes before its last tab closes. Resolves with whether it may. */
export const mayClose = async (services: Services, at: FilesAt, path: string): Promise<boolean> => {
	const documents = sessionAt(services, at)?.documents;
	const doc = documents?.store.getState().open.get(path);
	if (!documents || !doc?.dirty || panesShowing(services, at, path) > 1) return true;
	const answer = await requestAnswer(services, {
		title: t("Save the changes to {{name}}?", { name: nameOf(path) }),
		detail: t("They're lost if you don't."),
		action: t("Save"),
		safe: true,
		alternative: t("Don't save"),
	});
	if (answer === "alternative") return true;
	return answer === "action" && (await documents.save(path));
};

/** What a window knows about leaving. */
type Leaving = {
	/** The question that's open, which every way of leaving shares. */
	open: Promise<boolean> | null;
	/** The texts you said to drop, each with a call that forgets that. */
	readonly dropped: Map<TextBuffer, () => void>;
	/** Says again whether there's anything to ask about. */
	look: () => void;
};

const leavingOf = perSource<Services, Leaving>(() => ({
	open: null,
	dropped: new Map(),
	look: () => {},
}));

const bufferOf = ({ session, path }: ReturnType<typeof unsavedFiles>[number]) =>
	session.documents.store.getState().open.get(path)?.buffer ?? null;

// The unsaved files you haven't said to drop, of the checkouts `of` takes.
const toAskAbout = (services: Services, of: (at: FilesAt) => boolean = () => true) => {
	const { dropped } = leavingOf(services);
	return unsavedFiles(services).filter((file) => {
		const buffer = bufferOf(file);
		return of(file.at) && (buffer === null || !dropped.has(buffer));
	});
};

// Dropping a file holds until you type in it again, as you can while an
// update goes into place.
const drop = (services: Services, files: ReturnType<typeof unsavedFiles>): void => {
	const leaving = leavingOf(services);
	for (const file of files) {
		const buffer = bufferOf(file);
		if (!buffer || leaving.dropped.has(buffer)) continue;
		const stop = buffer.watch(() => {
			stop();
			leaving.dropped.delete(buffer);
			leaving.look();
		});
		leaving.dropped.set(buffer, stop);
	}
	leaving.look();
};

const ask = async (services: Services, of?: (at: FilesAt) => boolean): Promise<boolean> => {
	const files = toAskAbout(services, of);
	if (files.length === 0) return true;
	const answer = await requestAnswer(services, {
		title: t("Save the changes to {{count, number}} files?", { count: files.length }),
		detail: t("They're lost if you don't."),
		action: t("Save all"),
		safe: true,
		alternative: t("Don't save"),
		lines: {
			label: t("Not saved yet"),
			items: files.map((file) => file.path),
		},
	});
	if (answer === null) return false;
	if (answer === "alternative") {
		drop(services, files);
		return true;
	}
	await Promise.all(files.map(({ session, path }) => session.documents.save(path)));
	// One that didn't save says why on its tab, and what you typed meanwhile
	// isn't saved either.
	return toAskAbout(services, of).length === 0;
};

/**
 * Asks about the unsaved files of agents that are about to go, since nothing
 * reaches them after. Resolves with whether they may.
 */
export const mayDelete = (services: Services, agents: ReadonlySet<AgentId>): Promise<boolean> =>
	ask(services, (at) => at.kind === "agent" && agents.has(at.agent));

/** Asks about these agents' files again, as when they weren't deleted after all. */
export const keepAsking = (services: Services, agents: ReadonlySet<AgentId>): void => {
	const leaving = leavingOf(services);
	for (const file of unsavedFiles(services)) {
		const buffer = bufferOf(file);
		if (!buffer || file.at.kind !== "agent" || !agents.has(file.at.agent)) continue;
		leaving.dropped.get(buffer)?.();
		leaving.dropped.delete(buffer);
	}
	leaving.look();
};

/** Closes the files of agents that are gone, but for text you'd lose. */
export const closeDeleted = (services: Services, agents: ReadonlySet<AgentId>): void => {
	const api = panesOf(services).api();
	const unsaved = new Set(toAskAbout(services).map(({ at, path }) => `${keyOf(at)}\n${path}`));
	for (const pane of api ? editorPanes(api) : []) {
		const { at, path } = editorParams(pane)!;
		if (at.kind === "agent" && agents.has(at.agent) && !unsaved.has(`${keyOf(at)}\n${path}`))
			pane.api.close();
	}
};

/**
 * Asks about every unsaved file in one dialog before the window or the app
 * goes. Resolves with whether it may. Asked again while it's open, it's the
 * same dialog.
 */
export const mayLeave = (services: Services): Promise<boolean> => {
	const leaving = leavingOf(services);
	leaving.open ??= ask(services).finally(() => {
		leaving.open = null;
	});
	return leaving.open;
};

/** Has the app ask before it goes, while there are unsaved files. Returns a call that stops. */
export const watchLeaving = (services: Services): (() => void) => {
	const leaving = leavingOf(services);
	let any = false;
	leaving.look = () => {
		const now = toAskAbout(services).length > 0;
		if (now !== any) saysUnsaved((any = now));
	};
	const stops = [watchUnsaved(services, leaving.look), answerLeaving(() => mayLeave(services))];
	return () => {
		for (const stop of stops) stop();
		if (any) saysUnsaved(false);
		leaving.look = () => {};
		for (const stop of leaving.dropped.values()) stop();
		leaving.dropped.clear();
	};
};
