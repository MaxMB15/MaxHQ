// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The editor's shortcuts. They're heard while your keys are in a file or in
// the editor's column, before the app's, so Command and W closes the file
// there and the window anywhere else. What Monaco takes itself, such as
// Command and D, never gets here.

import type { Services } from "@/app/services";
import { closePanel } from "@/layout/close-guard";
import { editorParams } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import { matches, type Press, SHORTCUTS } from "@/layout/shortcuts";
import { togglePalette } from "@/palette/store";

import { askAboutLines } from "./ask";
import { closeColumn, columnOf, showColumn } from "./column-store";
import { step } from "./history";
import { openAt } from "./open";
import { codeOf } from "./open-editors";
import { sessionAt, unsavedFiles } from "./sessions";

/** Marks what's part of the editor: a file's pane, or the column. */
export const EDITOR_PART = "data-editor-part";

/** Whether an element is in the editor. */
export const inEditor = (at: Element | null): boolean => !!at?.closest(`[${EDITOR_PART}]`);

/** The file of the active pane, if it shows one. */
const fileHere = (services: Services) => {
	const pane = panesOf(services).api()?.activePanel;
	const params = editorParams(pane);
	return pane && params ? { pane, ...params } : null;
};

/** Saves the file you're in. */
export const saveHere = (services: Services): void => {
	const file = fileHere(services);
	if (file) void sessionAt(services, file.at)?.documents.save(file.path);
};

/** Saves every file that has changes, in every checkout that's open. */
export const saveEvery = (services: Services): void => {
	for (const { session, path } of unsavedFiles(services)) void session.documents.save(path);
};

/** Shows the column's files, or closes it. */
export const toggleColumn = (services: Services): void => {
	const { open, view } = columnOf(services);
	if (!open) return showColumn(services, view);
	closeColumn(services);
	const file = fileHere(services);
	if (file) codeOf(file.pane.id)?.focus();
};

/** Goes back or forward through the places you were in. */
export const goBack = (services: Services, by: 1 | -1): void => {
	const place = step(services, by);
	if (place) openAt(services, place.at, place.path, { spot: place });
};

/** What a press does in the editor, or null when it isn't one of its keys. */
export const editorCommandFor = (services: Services, e: Press): (() => void) | null => {
	const file = fileHere(services);
	if (matches(e, SHORTCUTS.editorSave)) return () => saveHere(services);
	if (matches(e, SHORTCUTS.editorSaveAll) || matches(e, SHORTCUTS.settle))
		return () => saveEvery(services);
	if (matches(e, SHORTCUTS.editorClose) || matches(e, SHORTCUTS.close))
		return () => {
			if (file) closePanel(file.pane);
			else closeColumn(services);
		};
	if (matches(e, SHORTCUTS.editorColumn)) return () => toggleColumn(services);
	if (matches(e, SHORTCUTS.editorExplorer)) return () => showColumn(services, "explorer");
	if (matches(e, SHORTCUTS.editorChanges)) return () => showColumn(services, "changes");
	// The palette goes by this key in many editors.
	if (matches(e, SHORTCUTS.pin)) return () => togglePalette(services);
	if (matches(e, SHORTCUTS.editorBack)) return () => goBack(services, -1);
	if (matches(e, SHORTCUTS.editorForward)) return () => goBack(services, 1);
	if (!file) return null;
	const { at, path, look, pane } = file;
	if (matches(e, SHORTCUTS.editorSplit))
		return () => openAt(services, at, path, { split: true, look });
	if (matches(e, SHORTCUTS.editorAsk))
		return () => {
			const code = codeOf(pane.id);
			const facts = sessionAt(services, at)?.documents.store.getState().open.get(path)?.facts;
			if (code) void askAboutLines(services, at, path, code, facts?.secret === true);
		};
	return null;
};
