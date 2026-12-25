// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a text box shows over itself while something it takes is dragged on
// it: what lands, and where it goes. It covers the text, so it says "at the
// cursor" once there's some. A field one line high shows it on one line.

import type { Agent } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { NoteRef } from "@maxhq/shared/pills/draft";
import { draggedName } from "@maxhq/shared/ui/rows";
import { shownTitle } from "@maxhq/shared/view/notes";
import { StickyNote, TextQuote, Upload } from "lucide-react";

import { AgentIcon } from "@/agent-view/icons";
import { cn } from "@/lib/utils";

/** What's dragged over a box: agents, a note, a quote, or files. */
export type DragOver = {
	readonly agents: readonly Agent[] | null;
	readonly note: NoteRef | null;
	readonly quote: boolean;
};

export type DropOverlayProps = {
	readonly over: DragOver;
	/** Whether the box has text, so a drop lands at the caret in it. */
	readonly hasContent: boolean;
	/** Why a note can't land, or null when it can. */
	readonly noteBlocked?: string | null;
	/** Who gets what lands, under what the drop does. Left out, it keeps to one line. */
	readonly to?: string;
	readonly className?: string;
};

const dropWords = (
	{ agents, note, quote }: DragOver,
	atCaret: string,
	noteBlocked: string | null
): string => {
	if (agents)
		return translate("Drop to add {{draggedName}}{{atCaret}}", {
			draggedName: draggedName(agents),
			atCaret,
		});
	if (note)
		return (
			noteBlocked ??
			translate("Drop to add {{shownTitle}}{{atCaret}}", {
				shownTitle: shownTitle(note.title),
				atCaret,
			})
		);
	return quote
		? translate("Drop to add the quote{{atCaret}}", { atCaret })
		: translate("Drop to attach{{atCaret}}", { atCaret });
};

/** The overlay, for a box that's positioned. */
export const DropOverlay = ({
	over,
	hasContent,
	noteBlocked = null,
	to,
	className,
}: DropOverlayProps) => {
	useI18n();
	const line = to === undefined;
	const icon = cn("text-primary", line ? "size-4" : "size-5");
	const [agent] = over.agents ?? [];
	return (
		<div
			aria-hidden
			className={cn(
				"pointer-events-none absolute -inset-px grid place-items-center rounded-[10px] border-[1.5px] border-dashed border-primary bg-subpanel/90",
				className
			)}
		>
			<div
				className={cn(
					"flex min-w-0 items-center text-center",
					line ? "gap-2" : "flex-col gap-1"
				)}
			>
				{agent ? (
					<AgentIcon agent={agent} size={line ? 16 : 20} className="text-primary" />
				) : over.note ? (
					<StickyNote className={icon} />
				) : over.quote ? (
					<TextQuote className={icon} />
				) : (
					<Upload className={icon} />
				)}
				<span
					className={cn(
						"font-semibold text-foreground-strong",
						line ? "truncate text-[13px]" : "text-[13.5px]"
					)}
				>
					{dropWords(over, hasContent ? translate(" at the cursor") : "", noteBlocked)}
				</span>
				{line ? null : <span className="text-[11.5px] text-muted-foreground">{to}</span>}
			</div>
		</div>
	);
};
