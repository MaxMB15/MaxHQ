// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The line a finished turn's steps fold into: how long the agent worked,
// how many steps that took and how many failed. A click shows them.

import { ChevronDown, ChevronRight, ListCollapse } from "lucide-react";

import { foldWords } from "@maxhq/shared/agent-view/format";
import { useI18n } from "@maxhq/shared/i18n";
import type { Fold } from "@maxhq/shared/timeline/folds";

/** A finished turn's steps, as one line. */
export const TurnFold = ({ fold, onToggle }: { fold: Fold; onToggle: (key: string) => void }) => {
	useI18n();
	const { line, failed } = foldWords(fold);
	const Chevron = fold.open ? ChevronDown : ChevronRight;
	return (
		<button
			type="button"
			aria-expanded={fold.open}
			onClick={() => onToggle(fold.key)}
			className="inline-flex h-6 w-fit max-w-full cursor-pointer items-center gap-2 rounded-md pr-2 pl-1.5 text-[12.5px] text-muted-foreground tabular-nums hover:bg-accent"
		>
			<ListCollapse size={14} strokeWidth={1.9} aria-hidden className="shrink-0" />
			<span className="min-w-0 truncate">{line}</span>
			{failed ? (
				<>
					<span aria-hidden>·</span>
					<span className="shrink-0 text-status-error-text">{failed}</span>
				</>
			) : null}
			<Chevron size={10} strokeWidth={2.4} aria-hidden className="shrink-0" />
		</button>
	);
};
