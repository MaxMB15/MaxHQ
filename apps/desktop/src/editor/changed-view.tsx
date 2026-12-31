// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Source control: the files that differ from the last commit, each a click
// from its diff, whose new side you can type in. It lists what git marks in
// the Explorer, so the two never disagree. Commit, Push and Open PR are in
// the Changes pane, which the button on top opens.

import { FileDiff } from "lucide-react";
import { useRef } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { IconButton } from "@/components/ui/button";
import { panesOf } from "@/layout/panes";
import { cn } from "@/lib/utils";
import type { FileMark, FilesAt } from "@maxhq/shared/bindings";
import { folderOf } from "@maxhq/shared/editor/paths";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

import { showInExplorer, useAsked } from "./column-store";
import { FileIcon } from "./file-icon";
import { MARK_LETTERS, MARK_TONES, markWord } from "./marks";
import { editorTakes, openAt } from "./open";
import { openRow } from "./explorer-actions";
import { RowList, type RowListHandle } from "./row-list";
import { TrustRow } from "./trust-row";
import { ViewTitle } from "./view-title";

const markKey = (row: FileMark) => row.path;

export const ChangedView = ({ at, session }: { at: FilesAt; session: EditorSession }) => {
	const { t } = useI18n();
	const services = useServices();
	const { root, marked, markedMore, trust } = useStore(session.explorer.store);
	const list = useRef<RowListHandle>(null);
	useAsked(services, () => list.current?.focus());
	const open = (row: FileMark, stay: boolean) => {
		const how = { quiet: stay, preview: stay };
		// A folder git doesn't track yet has no diff, and the Changes pane shows
		// what a deleted file had.
		if (row.path.endsWith("/")) return showInExplorer(services, at, row.path.slice(0, -1));
		if (row.mark === "deleted") {
			if (at.kind === "agent") panesOf(services).openChanges(at.agent);
			return;
		}
		if (editorTakes(row.path)) openAt(services, at, row.path, { ...how, look: "diff" });
		else openRow(services, at, row.path, how);
	};
	return (
		<>
			<ViewTitle
				actions={
					at.kind === "agent" ? (
						<IconButton
							icon={FileDiff}
							label={t("Open the changes, to commit them")}
							className="size-[22px]"
							onClick={() => panesOf(services).openChanges(at.agent)}
						/>
					) : null
				}
			>
				{marked.length > 0
					? t("{{count, number}} changed files", { count: marked.length })
					: t("Source control")}
			</ViewTitle>
			<TrustRow at={at} session={session} />
			{root && !trust && marked.length === 0 ? (
				<p className="px-3 py-1 text-[12px] text-muted-foreground">
					{root.git
						? t("Nothing changed since the last commit.")
						: t("These files aren't in a git repository.")}
				</p>
			) : (
				<RowList
					ref={list}
					label={t("Changed files")}
					rows={marked}
					keyOf={markKey}
					onOpen={open}
				>
					{(row) => {
						const path = row.path.replace(/\/$/, "");
						return (
							<>
								<FileIcon path={path} />
								<span
									title={`${path}\n${markWord(row.mark)}`}
									className={cn(
										"max-w-full shrink-0 truncate",
										MARK_TONES[row.mark],
										row.mark === "deleted" && "line-through"
									)}
								>
									{nameOf(path)}
								</span>
								<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
									{folderOf(path)}
								</span>
								<span
									aria-label={markWord(row.mark)}
									className={cn(
										"w-3 shrink-0 text-center text-[11px] font-[550]",
										MARK_TONES[row.mark]
									)}
								>
									{MARK_LETTERS[row.mark]}
								</span>
							</>
						);
					}}
				</RowList>
			)}
			{markedMore ? (
				<p className="px-3 py-1.5 text-[11.5px] text-muted-foreground">
					{t("There are more than this shows.")}
				</p>
			) : null}
		</>
	);
};
