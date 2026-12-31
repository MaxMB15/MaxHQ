// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The last of what a running command printed, under its row. The box keeps
// one height from the first line on, so the conversation around it stays
// put. It follows the end, and scrolled up it holds still until you're back
// there. Only the lines it holds are read for their colors.

import { ChevronUp } from "lucide-react";
import { memo, useMemo, useState } from "react";

import { t, useI18n } from "@maxhq/shared/i18n";

import { AnsiLines, ansiLines } from "../ansi-text";
import { Detail } from "./tool-row";

/** How many of a running command's last lines the box holds, to scroll up in. */
export const LIVE_LINES = 40;

// Within this many pixels of the end, it follows.
const AT_END = 8;

export const LiveOutput = memo(function LiveOutput({
	text,
	onShowAll,
}: {
	text: string;
	/** Opens all of the output, or null when these lines are all of it. */
	onShowAll: (() => void) | null;
}) {
	useI18n();
	// What it showed as you scrolled up in it, or null while it follows.
	const [held, setHeld] = useState<string | null>(null);
	const shown = held ?? text;
	const lines = useMemo(() => ansiLines(shown), [shown]);
	return (
		<Detail className="flex h-[204px] flex-col">
			{onShowAll ? (
				<button
					type="button"
					onClick={onShowAll}
					className="flex h-6 w-full shrink-0 cursor-pointer items-center gap-1.5 border-b border-secondary px-2.5 text-[11.5px] text-muted-foreground hover:bg-accent"
				>
					<ChevronUp size={10} strokeWidth={2.4} aria-hidden />
					{t("Show all")}
				</button>
			) : null}
			{/* Laid out from its end up, so the end stays in view with no script:
			    there, scrollTop is 0, and further up it's below 0. */}
			<div
				role="log"
				aria-live="off"
				aria-label={t("Output")}
				onScroll={({ currentTarget }) =>
					setHeld(currentTarget.scrollTop < -AT_END ? shown : null)
				}
				onWheel={(event) => {
					const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
					// A step up it takes itself doesn't take the conversation off its end.
					if (event.deltaY < 0 && scrollHeight - clientHeight + scrollTop > 1)
						event.stopPropagation();
				}}
				className="flex min-h-0 flex-1 flex-col-reverse overflow-auto"
			>
				<pre className="mb-auto w-max min-w-full px-2.5 pt-1.5 pb-[7px] font-mono text-[11.5px] leading-[19px] text-secondary-foreground">
					<AnsiLines lines={lines} />
				</pre>
			</div>
		</Detail>
	);
});
