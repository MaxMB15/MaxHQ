// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Opening a file in the editor: from the Explorer, Go to File and search,
// which name it from the checkout's top, and from a message, a tool's row or
// a diff, which name it as the agent does. One outside the checkout, and one
// that isn't text, such as a picture, opens in the viewer instead.

import { opensInMaxhq } from "@/agent-view/editor-prefs";
import type { Services } from "@/app/services";
import { focusPane } from "@/layout/commands";
import {
	editorPanes,
	editorParams,
	type EditorTabOptions,
	recentFiles,
} from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import { viewerKind } from "@maxhq/shared/agent-view/viewer-files";
import type { AgentId, FilesAt } from "@maxhq/shared/bindings";
import { opensFiles } from "@maxhq/shared/editor/files";

import { columnOf, showColumn } from "./column-store";
import { warmMonaco } from "./monaco";
import { pathIn } from "./paths";
import { askReveal, type Spot } from "./reveal";
import { checkoutOf, deviceAt, keyOf, rootOf } from "./sessions";

/** How to open a file in the editor. */
export type OpenInEditor = EditorTabOptions & {
	/** Where in it to put the cursor. */
	readonly spot?: Spot;
	/** Leaves your keys where they are, as looking through a list does. */
	readonly quiet?: boolean;
	/** What it shows, the text unless it says otherwise. */
	readonly look?: "text" | "diff";
};

/** Opens a file by its path from the checkout's top. */
export const openAt = (
	services: Services,
	at: FilesAt,
	path: string,
	{ spot, quiet = false, look, ...options }: OpenInEditor = {}
): void => {
	warmMonaco();
	const { mode, pullsOf } = services.ui.getState();
	if (mode !== "projects" || pullsOf !== null)
		services.ui.setState({ mode: "projects", pullsOf: null });
	panesOf(services).openEditor({ at, path, look }, options);
	// After its pane is the active one, which is the one that answers.
	if (spot || !quiet) askReveal(at, path, { spot: spot ?? null, focus: !quiet });
};

/** Goes to the pane of an open file, by the pane's ID, with your keys in its text. */
export const showFile = (services: Services, id: string): void => {
	const pane = panesOf(services).api()?.getPanel(id);
	const params = editorParams(pane);
	if (!pane || !params) return;
	focusPane(pane);
	askReveal(params.at, params.path, { spot: null, focus: true });
};

/** The files open here of a checkout, the one you were in last first. */
export const recentPaths = (services: Services, at: FilesAt): string[] => {
	const api = panesOf(services).api();
	if (!api) return [];
	return recentFiles(api).flatMap((id) => {
		const params = editorParams(api.getPanel(id));
		return params && keyOf(params.at) === keyOf(at) ? [params.path] : [];
	});
};

/** Whether the device of the agent's files is one the editor reaches. */
export const reachesFiles = (services: Services, at: FilesAt): boolean => {
	const { view } = services.view.getState();
	const device = deviceAt(view, at);
	return device !== undefined && opensFiles(view, device);
};

/** Whether the editor takes a file at `path`: text, and Markdown with it. */
export const editorTakes = (path: string): boolean => {
	const kind = viewerKind(path);
	return kind === null || kind === "code" || kind === "markdown";
};

/** Opens a file an agent named in the editor, or in the viewer where the editor can't. */
export const editFile = async (
	services: Services,
	agent: AgentId,
	named: string,
	{ line, split }: { readonly line?: number; readonly split?: boolean } = {}
): Promise<void> => {
	const at = checkoutOf(services, agent);
	const view = () => panesOf(services).openFile(agent, named, { line, split });
	if (!editorTakes(named) || !reachesFiles(services, at)) return view();
	let path: string | null = null;
	try {
		path = pathIn(await rootOf(services, at), named);
	} catch {
		// The viewer says what's wrong with it.
	}
	if (path === null) return view();
	openAt(services, at, path, { split, ...(line === undefined ? {} : { spot: { line } }) });
};

// Whether you have files open here now, whatever Open in is set to.
const editing = (services: Services): boolean => {
	const api = panesOf(services).api();
	return columnOf(services).open || (api !== null && editorPanes(api).length > 0);
};

/**
 * Whether files open in the editor: when Open in is set to MaxHQ, or while
 * you have files open in it.
 */
export const usesEditor = (services: Services): boolean =>
	opensInMaxhq(services) || editing(services);

/** Opens a file an agent named, in the editor or in the viewer. */
export const openNamed = (
	services: Services,
	agent: AgentId,
	named: string,
	options: { readonly line?: number; readonly split?: boolean } = {}
): void => {
	if (usesEditor(services)) void editFile(services, agent, named, options);
	else panesOf(services).openFile(agent, named, options);
};

/** Opens the Explorer on a checkout, which is what Open in MaxHQ does. */
export const openExplorer = (services: Services, at: FilesAt): void => {
	warmMonaco();
	showColumn(services, "explorer", at);
};
