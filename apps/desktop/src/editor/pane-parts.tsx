// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file's tab and pane among the others. A tab you only look at is in
// italics, one with changes that aren't saved has a dot where its close
// button is, and one whose name another tab has says its folder too.

import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from "dockview-react";
import { useCallback, useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { useUi } from "@/app/services";
import { ErrorBoundary } from "@/components/error-boundary";
import { keepTab } from "@/layout/editor-tabs";
import type { EditorParams } from "@/layout/pane-id";
import { useWindowVisible } from "@/layout/shown";
import { cn } from "@/lib/utils";
import { PaneTab, useDockValue, usePanelVisible } from "@/main-area/pane-tab";
import { useLingerMs } from "@/settings/linger-prefs";
import type { MarkKind } from "@maxhq/shared/bindings";
import { useShownLately } from "@maxhq/shared/data/shown-lately";
import type { OpenDocument } from "@maxhq/shared/editor/documents";
import type { ExplorerState } from "@maxhq/shared/editor/explorer";
import { folderOf } from "@maxhq/shared/editor/paths";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { EditorPaneFor, sameNamed } from "./editor-pane";
import { FileIcon } from "./file-icon";
import { MARK_TONES } from "./marks";
import { useSession } from "./sessions";

const noMarks = createStore<Pick<ExplorerState, "marks">>(() => ({ marks: new Map() }));
const noFiles = createStore<{ readonly open: ReadonlyMap<string, OpenDocument> }>(() => ({
	open: new Map(),
}));

/** An open file's tab. */
export const EditorTab = ({
	api,
	containerApi,
	params,
}: IDockviewPanelHeaderProps<EditorParams>) => {
	const { t } = useI18n();
	const { path, look } = params;
	const visible = usePanelVisible(api);
	const session = useSession(params.at);
	const unsaved = useStore(
		session?.documents.store ?? noFiles,
		(state) => state.open.get(path)?.dirty === true
	);
	const gone = useStore(
		session?.documents.store ?? noFiles,
		(state) => state.open.get(path)?.conflict?.disk === null
	);
	const mark: MarkKind | null = useStore(
		session?.explorer.store ?? noMarks,
		(state) => state.marks.get(path) ?? null
	);
	const twin = useDockValue(
		useCallback((notify) => containerApi.onDidLayoutChange(notify), [containerApi]),
		() => sameNamed(containerApi, path)
	);
	const pane = useCallback(() => containerApi.getPanel(api.id), [api, containerApi]);
	const preview = params.preview === true;
	// Moving a tab to another group says you mean to keep it.
	useEffect(() => {
		if (!preview) return;
		const moving = api.onDidGroupChange(() => keepTab(pane()));
		return () => moving.dispose();
	}, [api, pane, preview]);
	const name = nameOf(path);
	const title = look === "diff" ? t("{{name}} (changes)", { name }) : name;
	return (
		<div
			className="h-full"
			title={preview ? t("{{path}}, double-click to keep it open", { path }) : path}
			onDoubleClick={() => keepTab(pane())}
		>
			<PaneTab
				api={api}
				title={title}
				visible={visible}
				unsaved={unsaved}
				lead={<FileIcon path={path} size={13} />}
				titleClassName={cn(
					preview && "italic",
					gone && "line-through",
					mark && MARK_TONES[mark]
				)}
			>
				{twin ? (
					<span className="max-w-[16ch] truncate text-[11px] text-muted-foreground">
						{folderOf(path) || t("top folder")}
					</span>
				) : null}
			</PaneTab>
		</div>
	);
};

/**
 * What a file's pane shows. Out of sight a while, its editor goes and its
 * text stays, and showing the tab makes the editor again where you were.
 */
export const EditorPane = ({ api, params }: IDockviewPanelProps<EditorParams>) => {
	const panelVisible = usePanelVisible(api);
	const windowVisible = useWindowVisible();
	const projects = useUi((s) => s.mode === "projects");
	const shown = panelVisible && windowVisible && projects;
	const kept = useShownLately(shown, useLingerMs());
	return (
		<ErrorBoundary part="editor pane" className="bg-background">
			<EditorPaneFor
				id={api.id}
				at={params.at}
				path={params.path}
				look={params.look}
				visible={kept}
			/>
		</ErrorBoundary>
	);
};
