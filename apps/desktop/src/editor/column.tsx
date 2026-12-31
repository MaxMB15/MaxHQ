// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The editor's column, in the place of an agent's sub-agents and with their
// look: the files, a search through them and what changed, on the checkout
// of the pane you're in. It draws nothing while it's closed.

import {
	ChevronLeft,
	CopyMinus,
	FilePlus2,
	Files,
	FolderPlus,
	GitBranch,
	type LucideIcon,
	Search,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { useServices, useUi, useView } from "@/app/services";
import { IconButton } from "@/components/ui/button";
import { ErrorBoundary } from "@/components/error-boundary";
import { ResizeEdge } from "@/components/resize-edge";
import { ariaKeys, keyHint, SHORTCUTS, type ShortcutId } from "@/layout/shortcuts";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { ChangedView } from "./changed-view";
import {
	clampColumn,
	closeColumn,
	COLUMN_WIDTH,
	type Column,
	type ColumnView,
	columnWidthPref,
	showColumn,
	useAsked,
	useColumn,
} from "./column-store";
import { Explorer, type ExplorerHandle } from "./explorer";
import { EDITOR_PART } from "./keys";
import { warmMonaco } from "./monaco";
import { SearchView } from "./search-view";
import { keyOf, useSession } from "./sessions";
import { ViewTitle } from "./view-title";

const VIEWS: readonly {
	readonly view: ColumnView;
	readonly icon: LucideIcon;
	readonly shortcut: ShortcutId;
}[] = [
	{ view: "explorer", icon: Files, shortcut: "editorExplorer" },
	{ view: "search", icon: Search, shortcut: "searchFiles" },
	{ view: "changes", icon: GitBranch, shortcut: "editorChanges" },
];

/** What a view of the column is called. */
const useViewName = () => {
	const { t } = useI18n();
	return (view: ColumnView): string =>
		view === "explorer" ? t("Explorer") : view === "search" ? t("Search") : t("Source control");
};

const ExplorerView = ({
	at,
	session,
	column,
}: {
	at: FilesAt;
	session: EditorSession;
	column: Column;
}) => {
	const { t } = useI18n();
	const top = useStore(session.explorer.store, (state) => state.root?.path);
	const tree = useRef<ExplorerHandle>(null);
	useAsked(useServices(), () => tree.current?.focus());
	return (
		<>
			<ViewTitle
				actions={
					top === undefined ? null : (
						<>
							<IconButton
								icon={FilePlus2}
								label={t("New file")}
								className="size-[22px]"
								onClick={() => tree.current?.make("file")}
							/>
							<IconButton
								icon={FolderPlus}
								label={t("New folder")}
								className="size-[22px]"
								onClick={() => tree.current?.make("folder")}
							/>
							<IconButton
								icon={CopyMinus}
								label={t("Close every folder")}
								className="size-[22px]"
								onClick={() => session.explorer.collapse()}
							/>
						</>
					)
				}
			>
				<span title={top}>{top === undefined ? t("Files") : nameOf(top)}</span>
			</ViewTitle>
			<Explorer ref={tree} at={at} session={session} point={column.row} />
		</>
	);
};

const Open = ({ column, at }: { column: Column; at: FilesAt }) => {
	const { t } = useI18n();
	const services = useServices();
	const width = columnWidthPref.use(services);
	const [dragging, setDragging] = useState<number | null>(null);
	const session = useSession(at);
	const nameOfView = useViewName();
	const gone = useView((s) => at.kind === "agent" && !s.view.tables.agent.has(at.agent));
	const { view } = column;
	// The first file is a click away.
	useEffect(warmMonaco, []);
	const save = (next: number) => columnWidthPref.set(services, clampColumn(next));
	return (
		<aside
			aria-label={nameOfView(view)}
			{...{ [EDITOR_PART]: "column" }}
			// It gives up width before the main area gets less than it needs.
			className="relative flex min-w-[180px] shrink-[1000] animate-slide-in flex-col border-r border-sidebar-border bg-subpanel shadow-side"
			style={
				{ width: dragging ?? width, "--dot-surface": "var(--subpanel)" } as CSSProperties
			}
		>
			<div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-sidebar-border px-1.5">
				<div role="tablist" aria-label={t("Editor views")} className="flex flex-1 gap-0.5">
					{VIEWS.map(({ view: one, icon, shortcut }) => {
						const name = nameOfView(one);
						return (
							<IconButton
								key={one}
								icon={icon}
								label={name}
								role="tab"
								aria-selected={view === one}
								aria-keyshortcuts={ariaKeys(SHORTCUTS[shortcut])}
								title={`${name} ${keyHint(SHORTCUTS[shortcut])}`}
								onClick={() => showColumn(services, one, at)}
								className="size-7 rounded-md aria-selected:bg-secondary aria-selected:text-foreground"
							/>
						);
					})}
				</div>
				<IconButton
					icon={ChevronLeft}
					label={`${t("Close the files")} ${keyHint(SHORTCUTS.editorColumn)}`}
					onClick={() => closeColumn(services)}
				/>
			</div>
			<div
				role="tabpanel"
				aria-label={nameOfView(view)}
				className="flex min-h-0 flex-1 flex-col"
			>
				{gone || !session ? null : view === "explorer" ? (
					<ExplorerView key={keyOf(at)} at={at} session={session} column={column} />
				) : view === "search" ? (
					<SearchView at={at} session={session} />
				) : (
					<ChangedView at={at} session={session} />
				)}
			</div>
			<ResizeEdge
				label={t("Resize the files")}
				side="right"
				width={dragging ?? width}
				min={COLUMN_WIDTH.least}
				max={COLUMN_WIDTH.most}
				onDrag={(next) => setDragging(clampColumn(next))}
				onDone={(next) => {
					save(next ?? dragging ?? width);
					setDragging(null);
				}}
				onReset={() => save(COLUMN_WIDTH.usual)}
			/>
		</aside>
	);
};

/** The column while it's open, or `children`, which it stands in for. */
export const EditorColumn = ({ children }: { children: ReactNode }) => {
	const services = useServices();
	const column = useColumn(services);
	const projects = useUi((s) => s.mode === "projects");
	if (!column.open || !column.at || !projects) return children;
	return (
		<ErrorBoundary
			part="files"
			className="h-auto w-[260px] shrink-0 border-r border-sidebar-border bg-subpanel px-4"
		>
			<Open column={column} at={column.at} />
		</ErrorBoundary>
	);
};
