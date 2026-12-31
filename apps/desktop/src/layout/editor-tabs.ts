// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which tab a file opens in. A file that's open somewhere shows there. Any
// other goes to the group you last had a file in, or beside the agent when
// there's none yet. One you only look at takes a preview tab, in italics, and
// the next one takes its place until you keep it: by editing it, a double
// click, or moving its tab.

import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import { focusPane } from "./commands";
import { type EditorParams, paneId, paneParams } from "./pane-id";
import { type OpenOptions, paneFor, placeFor } from "./panes";

/** How to open a file in the editor. */
export type EditorTabOptions = Pick<OpenOptions, "split"> & {
	/** Whether the next file takes its tab. */
	readonly preview?: boolean;
};

/** What an editor's pane was given, or null for another kind. */
export const editorParams = (pane: IDockviewPanel | undefined): EditorParams | null => {
	if (!pane) return null;
	const params = paneParams(pane.id);
	if (params.kind !== "editor") return null;
	const { preview } = (pane.params ?? {}) as Partial<EditorParams>;
	return preview ? { ...params, preview } : params;
};

/** Every open file's pane. */
export const editorPanes = (api: DockviewApi): IDockviewPanel[] =>
	api.panels.filter((pane) => editorParams(pane) !== null);

/** Whether two panes show the same thing of the same file. */
const same = (a: EditorParams, b: EditorParams): boolean =>
	paneId({ ...a, copy: 0 }) === paneId({ ...b, copy: 0 });

// The group each instance last had a file in front of you in, and the panes
// of files in the order you were in them, the last one first.
const lastGroups = new WeakMap<DockviewApi, string>();
const lastPanes = new WeakMap<DockviewApi, readonly string[]>();

/** The panes files are open in, by their IDs, the one you were in last first. */
export const recentFiles = (api: DockviewApi): string[] => {
	const open = editorPanes(api).map((pane) => pane.id);
	const last = (lastPanes.get(api) ?? []).filter((id) => open.includes(id));
	return [...last, ...open.filter((id) => !last.includes(id))];
};

/** Remembers the group you last had a file in. Returns a call that stops. */
export const watchEditorGroup = (api: DockviewApi): (() => void) => {
	const look = () => {
		const pane = api.activePanel;
		if (!pane || !editorParams(pane)) return;
		lastGroups.set(api, pane.group.id);
		const others = recentFiles(api).filter((id) => id !== pane.id);
		lastPanes.set(api, [pane.id, ...others]);
	};
	look();
	const watching = api.onDidActivePanelChange(look);
	return () => watching.dispose();
};

/** The group files open in, or none while no file is open. */
export const homeGroup = (api: DockviewApi): DockviewGroupPanel | undefined => {
	const holds = (group: DockviewGroupPanel | undefined) => {
		const kinds = new Set(group?.panels.map((pane) => paneParams(pane.id).kind));
		// A picture opened from the same files counts too, away from the agents.
		return kinds.has("editor") || (kinds.has("file") && !kinds.has("agent"))
			? group
			: undefined;
	};
	const last = lastGroups.get(api);
	return (
		holds(api.activeGroup) ??
		holds(api.groups.find((group) => group.id === last)) ??
		api.groups.find(holds)
	);
};

/** The first copy of a file's pane that isn't open yet. */
const freeCopy = (api: DockviewApi, params: EditorParams): EditorParams => {
	let copy = 0;
	while (api.getPanel(paneId({ ...params, copy }))) copy += 1;
	return { ...params, copy };
};

/** Keeps a preview tab, so the next file gets one of its own. */
export const keepTab = (pane: IDockviewPanel | undefined): void => {
	const params = editorParams(pane);
	// dockview leaves a key out when it's undefined.
	if (params?.preview) pane!.api.updateParameters({ preview: undefined });
};

/** Opens a file in the tab the rules above give it. */
export const openEditorTab = (
	api: DockviewApi,
	params: EditorParams,
	title: string,
	{ preview = false, split = false }: EditorTabOptions
): void => {
	if (api.hasMaximizedGroup() && split) api.exitMaximizedGroup();
	if (split) {
		const beside = freeCopy(api, params);
		api.addPanel({ ...paneFor(beside, title), position: placeFor(api, true) });
		return;
	}
	const home = homeGroup(api);
	const open = [...(home?.panels ?? []), ...editorPanes(api)].find((pane) => {
		const shown = editorParams(pane);
		return shown !== null && same(shown, params);
	});
	if (open) {
		if (api.hasMaximizedGroup() && !open.api.isMaximized()) api.exitMaximizedGroup();
		if (!preview) keepTab(open);
		if (api.activePanel !== open) focusPane(open);
		return;
	}
	const next = freeCopy(api, preview ? { ...params, preview } : params);
	if (!home) {
		if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
		api.addPanel({ ...paneFor(next, title), position: placeFor(api, true) });
		return;
	}
	if (api.hasMaximizedGroup() && !home.api.isMaximized()) api.exitMaximizedGroup();
	const old = home.panels.find((pane) => editorParams(pane)?.preview);
	const at = home.activePanel ? home.panels.indexOf(home.activePanel) + 1 : home.panels.length;
	api.addPanel({
		...paneFor(next, title),
		position: {
			referenceGroup: home,
			direction: "within",
			index: old ? home.panels.indexOf(old) : at,
		},
	});
	old?.api.close();
};

/** Gives the panes of files under `from` their new path, each in its place. */
export const moveTabs = (
	api: DockviewApi,
	renamed: (params: EditorParams) => EditorParams | null,
	titleOf: (params: EditorParams) => string
): void => {
	for (const pane of editorPanes(api)) {
		const params = editorParams(pane)!;
		const next = renamed(params);
		if (!next) continue;
		const { group } = pane;
		const shown = group.activePanel === pane;
		const active = api.activePanel;
		const free = freeCopy(api, next);
		const made = api.addPanel({
			...paneFor(free, titleOf(free)),
			position: {
				referenceGroup: group,
				direction: "within",
				index: group.panels.indexOf(pane),
			},
			inactive: !shown,
		});
		pane.api.close();
		if (active && active !== pane && active !== made) focusPane(active);
	}
};
