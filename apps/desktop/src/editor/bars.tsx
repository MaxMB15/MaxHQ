// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bar over a file that needs you: an agent changed lines you changed
// too, the file or its agent was deleted, or a save didn't work.

import { CircleAlert, FileX2, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useView } from "@/app/services";
import { Button } from "@/components/ui/button";
import { writeClipboardText } from "@/native/clipboard";
import type { AgentId } from "@maxhq/shared/bindings";
import type { OpenDocument } from "@maxhq/shared/editor/documents";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { nameOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";

/** The title of the agent that changed a file, if it's known. */
export const useWriter = (by: AgentId | null | undefined): string | undefined =>
	useView((s) => (by ? s.view.tables.agent.get(by)?.title : undefined));

const Bar = ({
	icon: Icon,
	children,
	actions,
}: {
	icon: LucideIcon;
	children: ReactNode;
	actions: ReactNode;
}) => (
	<div
		role="alert"
		className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-status-busy/35 bg-status-busy/10 px-3 py-1.5 text-[12px] text-foreground"
	>
		<Icon aria-hidden size={14} strokeWidth={2} className="shrink-0 text-status-busy-text" />
		<span className="min-w-0 flex-[1_1_200px]">{children}</span>
		<span className="flex shrink-0 gap-1.5">{actions}</span>
	</div>
);

/** The bar over text you didn't save of an agent that was deleted elsewhere, which nothing reaches anymore. */
export const GoneBar = ({ text }: { text: () => string }) => {
	const { t } = useI18n();
	return (
		<Bar
			icon={CircleAlert}
			actions={
				<Button size="sm" onClick={() => void writeClipboardText(text())}>
					{t("Copy its text")}
				</Button>
			}
		>
			{t("This agent was deleted, so your changes can't be saved.")}
		</Bar>
	);
};

/** The bar, or nothing while all is well. */
export const FileBar = ({
	doc,
	session,
	comparing,
	onCompare,
	onClose,
	onDone,
}: {
	doc: OpenDocument;
	session: EditorSession;
	comparing: boolean;
	onCompare: (on: boolean) => void;
	/** Closes the tab, and the text with it. */
	onClose: () => void;
	/** Gives your keys back to the text. */
	onDone: () => void;
}) => {
	const { t } = useI18n();
	const { conflict, failure, path } = doc;
	const { documents } = session;
	const writer = useWriter(conflict?.by);
	const name = nameOf(path);
	if (conflict?.disk === null)
		return (
			<Bar
				icon={FileX2}
				actions={
					<>
						<Button
							size="sm"
							tone="primary"
							onClick={() => {
								documents.keepMine(path);
								void documents.save(path);
								onDone();
							}}
						>
							{t("Save it again")}
						</Button>
						<Button size="sm" onClick={onClose}>
							{t("Close")}
						</Button>
					</>
				}
			>
				{t("{{name}} was deleted. What you see is only here.", { name })}
			</Bar>
		);
	if (conflict)
		return (
			<Bar
				icon={TriangleAlert}
				actions={
					<>
						<Button
							size="sm"
							aria-pressed={comparing}
							onClick={() => onCompare(!comparing)}
						>
							{comparing ? t("Stop comparing") : t("Compare")}
						</Button>
						<Button
							size="sm"
							title={t("Your text stays, not saved yet, over the version on disk.")}
							onClick={() => {
								documents.keepMine(path);
								onDone();
							}}
						>
							{t("Keep mine")}
						</Button>
						<Button
							size="sm"
							title={t("The version on disk comes in. Undo brings yours back.")}
							onClick={() => {
								void documents.revert(path).catch(() => {});
								onDone();
							}}
						>
							{t("Take theirs")}
						</Button>
					</>
				}
			>
				{writer
					? t("{{agent}} changed lines you changed too.", { agent: writer })
					: t("Someone changed lines you changed too.")}
				{comparing ? (
					<span className="text-muted-foreground">
						{" "}
						{t("Red is on disk, green is yours.")}
					</span>
				) : null}
			</Bar>
		);
	if (failure)
		return (
			<Bar
				icon={CircleAlert}
				actions={
					doc.dirty ? (
						<Button
							size="sm"
							onClick={() => {
								void documents.save(path);
								onDone();
							}}
						>
							{t("Save again")}
						</Button>
					) : null
				}
			>
				{failure}
			</Bar>
		);
	return null;
};
